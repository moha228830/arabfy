-- m4 storefront (spec 9.1, 11.3, 11.7; CAT-7, THM-16, SEC-11).
-- Runs as arabfy_migrator. Backward-compatible by construction (spec 6): it
-- replaces two functions with the same signature, appends columns to a view and
-- adds one, and renames nothing.
--
-- What it settles:
--   * A store made through create_store has its store_profile row, written in the
--     same transaction (the storefront views join it: without it a store shows
--     nothing), and rename_store keeps the name in it true. Stores made before this
--     migration get theirs below.
--   * The storefront can read the search-engine fields of a product (migration
--     0011) and the old handles that redirect to it (CAT-7), through the pub_*
--     views like everything else it reads.

-- ---------------------------------------------------------------------------
-- store_profile follows the store.
--
-- The name goes to the column of its script: an Arabic name is the Arabic name,
-- any other is the English one, and the other column stays empty, which a reader
-- takes as "say it in the other language" (spec 5.2). The store's own language is
-- the profile's primary language, both languages are offered, and the contact
-- e-mail is the owner's until the merchant sets one.
-- ---------------------------------------------------------------------------
CREATE FUNCTION store_profile_name_ar(p_name text) RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE WHEN p_name ~ U&'[\0600-\06FF\0750-\077F]' THEN btrim(p_name) ELSE '' END
$$;

CREATE FUNCTION store_profile_name_en(p_name text) RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE WHEN p_name ~ U&'[\0600-\06FF\0750-\077F]' THEN '' ELSE btrim(p_name) END
$$;

CREATE OR REPLACE FUNCTION create_store(
  p_id uuid, p_name text, p_subdomain text, p_currency text, p_locale text,
  p_owner uuid, p_location_id uuid, p_location_name text, p_at timestamptz
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM public.store_assert_context(p_id, p_at);
  IF char_length(btrim(p_name)) NOT BETWEEN 1 AND 80 THEN
    RAISE EXCEPTION 'stores.name: a store has a name of 1 to 80 characters' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO public.stores (id, name, subdomain, currency, default_locale, owner_account_id, created_at, status_changed_at)
    VALUES (p_id, btrim(p_name), p_subdomain, p_currency, p_locale, p_owner, p_at, p_at);
  INSERT INTO public.store_members (store_id, account_id, role, created_at)
    VALUES (p_id, p_owner, 'owner', p_at);
  INSERT INTO public.locations (store_id, id, name, is_default, created_at)
    VALUES (p_id, p_location_id, p_location_name, true, p_at);
  INSERT INTO public.store_profile (store_id, name_ar, name_en, currency, locales, primary_locale, email, updated_at)
    VALUES (
      p_id,
      public.store_profile_name_ar(p_name),
      public.store_profile_name_en(p_name),
      p_currency,
      ARRAY['ar', 'en'],
      p_locale,
      (SELECT a.email FROM public.accounts a WHERE a.id = p_owner),
      p_at
    );
END
$$;

CREATE OR REPLACE FUNCTION rename_store(p_id uuid, p_name text) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM public.store_assert_context(p_id, now());
  IF char_length(btrim(p_name)) NOT BETWEEN 1 AND 80 THEN
    RAISE EXCEPTION 'stores.name: a store has a name of 1 to 80 characters' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.stores SET name = btrim(p_name) WHERE id = p_id AND status <> 'deleted';
  IF FOUND THEN
    UPDATE public.store_profile
       SET name_ar = public.store_profile_name_ar(p_name), name_en = public.store_profile_name_en(p_name), updated_at = now()
     WHERE store_id = p_id;
  END IF;
END
$$;

-- The stores made before this migration have no profile: write one for each, a
-- store at a time because the table's row level security names the store the
-- transaction is for (so the conflict clause, not a look at the table, skips a store that has one).
DO $$
DECLARE
  made record;
BEGIN
  FOR made IN
    SELECT s.id, s.name, s.currency, s.default_locale, a.email
      FROM public.stores s
      LEFT JOIN public.accounts a ON a.id = s.owner_account_id
     WHERE s.status <> 'deleted'
  LOOP
    PERFORM set_config('app.store_id', made.id::text, true);
    INSERT INTO public.store_profile (store_id, name_ar, name_en, currency, locales, primary_locale, email)
      VALUES (made.id, public.store_profile_name_ar(made.name), public.store_profile_name_en(made.name), made.currency,
              ARRAY['ar', 'en'], made.default_locale, made.email)
      ON CONFLICT (store_id) DO NOTHING;
  END LOOP;
  PERFORM set_config('app.store_id', '', true);
END
$$;

-- ---------------------------------------------------------------------------
-- The storefront's view of the search-engine fields (migration 0011). Appended at
-- the end, so the view the render role already reads keeps its columns and their
-- order. Published products only, as before.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW pub_catalog_products WITH (security_barrier = true) AS
SELECT p.store_id, p.id, p.handle, p.title_ar, p.title_en, p.description_ar, p.description_en,
       p.option_names_ar, p.option_names_en, p.fields, p.search_text, p.created_at,
       COALESCE((
         SELECT bool_or(v.available IS NULL OR v.available > 0)
         FROM catalog_variants v
         WHERE v.store_id = p.store_id AND v.product_id = p.id
       ), false) AS in_stock,
       p.seo_title_ar, p.seo_title_en, p.seo_description_ar, p.seo_description_en
FROM catalog_products p
WHERE p.published;

-- ---------------------------------------------------------------------------
-- Old product handles (CAT-7): the old handle and the product's present one,
-- for a product that is published. A handle that is live is never here (the
-- trigger of 0011 deletes the redirect the moment its handle is taken).
-- ---------------------------------------------------------------------------
CREATE VIEW pub_catalog_product_redirects WITH (security_barrier = true) AS
SELECT r.store_id, r.old_handle, p.handle AS handle
FROM catalog_product_redirects r
JOIN catalog_products p ON p.store_id = r.store_id AND p.id = r.product_id AND p.published;

REVOKE ALL ON pub_catalog_product_redirects FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT ON pub_catalog_product_redirects TO arabfy_app, arabfy_render;
