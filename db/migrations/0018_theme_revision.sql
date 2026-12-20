-- m5 storefront page revision (spec 11.6, THM-6, THM-13, THM-14). Runs as
-- arabfy_migrator. Backward-compatible by construction (spec 6): one new table,
-- one function and triggers on tables the storefront already reads; no column
-- or view changes.
--
-- Every store has a counter, `store_revision.revision`. The storefront's page
-- cache is keyed by it, so the counter must move whenever a page may have
-- changed, and it must move in the SAME transaction as the change: a reader
-- that sees the new data sees the new counter, and the other way round. That is
-- done here, by triggers, so no writer (use case, panel, import, a hand-written
-- repair) can forget it.
--
-- What moves it: a change to a product, a variant (price, titles, options,
-- position), a picture, a collection or its links, a redirect, a content type,
-- entry or page, the store's profile, the published theme version (publish,
-- supersede, rollback), and a variant crossing in or out of availability. What
-- does not: a stock count that stays above zero, or stays at zero (the theme
-- never sees the quantity: it shows `in_stock` only, spec 9.2), a draft theme
-- version, a gate result.
--
-- The counter is bumped when the transaction COMMITS (deferred constraint
-- triggers), once per store per transaction. Two reasons. First, the bump takes
-- a row lock on the store's counter; taken in the middle of a transaction it
-- would join the lock order of stock_reserve (variant rows first, CAT-4) and
-- could deadlock against a writer that holds the counter and then wants a
-- variant. Taken last, it is the only lock anyone waits for at that point.
-- Second, a transaction that changes a thousand rows pays for one bump.

CREATE TABLE store_revision (
  store_id uuid NOT NULL REFERENCES stores (id),
  -- Only ever goes up. A store nothing has changed in has no row: revision 0.
  revision bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id),
  CONSTRAINT store_revision_check CHECK (revision >= 0)
);

ALTER TABLE store_revision ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_revision FORCE ROW LEVEL SECURITY;

-- The application reads its own store's counter and writes nothing: the trigger
-- function below runs as the table's owner, which is the one role with a policy
-- that lets it write for the store the changed row belongs to.
CREATE POLICY tenant_read ON store_revision FOR SELECT
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY owner_write ON store_revision FOR ALL TO arabfy_migrator
  USING (true) WITH CHECK (true);

REVOKE ALL ON store_revision FROM arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT ON store_revision TO arabfy_app;

-- Moves the counter of the changed row's store, once per transaction. The flag
-- is a transaction-local setting, so a rolled back transaction (or savepoint)
-- takes it away together with the bump.
CREATE FUNCTION store_revision_bump() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  the_store uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.store_id ELSE NEW.store_id END;
  flag text := 'arabfy.revision_' || replace(the_store::text, '-', '');
BEGIN
  IF coalesce(current_setting(flag, true), '') = '' THEN
    PERFORM set_config(flag, 'bumped', true);
    INSERT INTO public.store_revision AS r (store_id, revision) VALUES (the_store, 1)
      ON CONFLICT (store_id) DO UPDATE SET revision = r.revision + 1;
  END IF;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION store_revision_bump() FROM PUBLIC;

-- Tables whose every change may alter a page.
DO $$
DECLARE
  watched text;
BEGIN
  FOREACH watched IN ARRAY ARRAY[
    'catalog_products', 'catalog_product_options', 'catalog_product_images', 'catalog_product_redirects',
    'catalog_collections', 'catalog_collection_products',
    'content_types', 'content_entries', 'content_pages',
    'store_profile'
  ]
  LOOP
    EXECUTE format(
      'CREATE CONSTRAINT TRIGGER store_revision_ins_del AFTER INSERT OR DELETE ON %I
         DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION store_revision_bump()',
      watched
    );
    -- A write that changes nothing changes no page.
    EXECUTE format(
      'CREATE CONSTRAINT TRIGGER store_revision_upd AFTER UPDATE ON %I
         DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*)
         EXECUTE FUNCTION store_revision_bump()',
      watched
    );
  END LOOP;
END
$$;

-- Variants: everything the theme shows moves it; the stock count does not,
-- except where it flips `in_stock` (available NULL or above zero).
CREATE CONSTRAINT TRIGGER store_revision_ins_del AFTER INSERT OR DELETE ON catalog_variants
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION store_revision_bump();
CREATE CONSTRAINT TRIGGER store_revision_upd AFTER UPDATE ON catalog_variants
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (
    to_jsonb(OLD) - 'available' IS DISTINCT FROM to_jsonb(NEW) - 'available'
    OR (OLD.available IS NULL OR OLD.available > 0) IS DISTINCT FROM (NEW.available IS NULL OR NEW.available > 0)
  )
  EXECUTE FUNCTION store_revision_bump();

-- Theme versions: what the store serves changes when a version becomes the
-- published one or stops being it (publish, supersede, rollback). A draft or a
-- gate result changes nothing a visitor sees.
CREATE CONSTRAINT TRIGGER store_revision_upd AFTER UPDATE ON theme_versions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status AND (OLD.status = 'published' OR NEW.status = 'published'))
  EXECUTE FUNCTION store_revision_bump();
