-- m15: what a person touched of a job's drafts (spec 12.2). Runs as arabfy_migrator. Backward-compatible by
-- construction (spec 6): one defaulted column on each of five tables, plus triggers; nothing is renamed or removed.
--
-- When a build job fails its theme is thrown away, and the drafts it made as data (products, collections, content)
-- must go with it, or the next build makes its own beside them and the merchant's list shows every item twice. But
-- a draft a person has worked on is theirs now. The database had no way to say "a person changed this": a product
-- has a version and a collection has nothing, and no row says who wrote last. So the row says it itself.
--
--   touched_by_person  true once anything other than the job that made the row has written to it, or to what hangs
--                      from it (a product's variants, pictures and options; a collection's products). It is set by
--                      triggers, never by the application, and never goes back to false.
--
-- The one way to NOT touch a row is to write as the AI job: the application says so by setting the transaction
-- setting `app.actor_kind` to 'ai_job' when an ai_job actor opens its store transaction (catalog `asActor`, content
-- `inStoreAs`). A write with no setting, or any other actor, is a person's. So a path that forgets to say it fails
-- on the safe side: the row reads as touched and is kept.

ALTER TABLE catalog_products ADD COLUMN touched_by_person boolean NOT NULL DEFAULT false;
ALTER TABLE catalog_collections ADD COLUMN touched_by_person boolean NOT NULL DEFAULT false;
ALTER TABLE content_types ADD COLUMN touched_by_person boolean NOT NULL DEFAULT false;
ALTER TABLE content_entries ADD COLUMN touched_by_person boolean NOT NULL DEFAULT false;
ALTER TABLE content_pages ADD COLUMN touched_by_person boolean NOT NULL DEFAULT false;

-- Rows that exist now were written before the triggers, so nothing says who touched them. What can be told is
-- told, and the rest is kept (the safe side): a draft that is no longer a draft, or that changed after the job
-- ended its last stretch (build_jobs.state_since), is a person's. Collections and types carry no change time, so
-- for them only a status that left `draft` counts; a type holding anything that is not the job's is kept at
-- clean-up time by its entries, not by this flag.
DO $$
DECLARE
  made record;
BEGIN
  FOR made IN SELECT s.id FROM public.stores s WHERE s.status <> 'deleted' LOOP
    PERFORM set_config('app.store_id', made.id::text, true);
    UPDATE public.catalog_products p SET touched_by_person = true
     WHERE p.created_by_job IS NOT NULL
       AND (p.status <> 'draft' OR p.updated_at > (SELECT j.state_since FROM public.build_jobs j WHERE j.store_id = p.store_id AND j.id = p.created_by_job));
    UPDATE public.catalog_collections c SET touched_by_person = true
     WHERE c.created_by_job IS NOT NULL AND c.status <> 'draft';
    UPDATE public.content_entries e SET touched_by_person = true
     WHERE e.created_by_job IS NOT NULL
       AND (e.status <> 'draft' OR e.updated_at > (SELECT j.state_since FROM public.build_jobs j WHERE j.store_id = e.store_id AND j.id = e.created_by_job));
    UPDATE public.content_pages g SET touched_by_person = true
     WHERE g.created_by_job IS NOT NULL
       AND (g.status <> 'draft' OR g.updated_at > (SELECT j.state_since FROM public.build_jobs j WHERE j.store_id = g.store_id AND j.id = g.created_by_job));
  END LOOP;
  PERFORM set_config('app.store_id', '', true);
END
$$;

-- A change of the row itself.
CREATE FUNCTION person_touch_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.created_by_job IS NOT NULL AND coalesce(current_setting('app.actor_kind', true), '') <> 'ai_job' THEN
    NEW.touched_by_person := true;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER person_touch BEFORE UPDATE ON catalog_products FOR EACH ROW EXECUTE FUNCTION person_touch_row();
CREATE TRIGGER person_touch BEFORE UPDATE ON catalog_collections FOR EACH ROW EXECUTE FUNCTION person_touch_row();
CREATE TRIGGER person_touch BEFORE UPDATE ON content_types FOR EACH ROW EXECUTE FUNCTION person_touch_row();
CREATE TRIGGER person_touch BEFORE UPDATE ON content_entries FOR EACH ROW EXECUTE FUNCTION person_touch_row();
CREATE TRIGGER person_touch BEFORE UPDATE ON content_pages FOR EACH ROW EXECUTE FUNCTION person_touch_row();

-- A change to what hangs from a product (variants, pictures, options) touches the product; a change to which
-- products a collection holds touches the collection. The parent's own trigger above does the marking.
CREATE FUNCTION person_touch_product() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  the_store uuid := coalesce(NEW.store_id, OLD.store_id);
  the_product uuid := coalesce(NEW.product_id, OLD.product_id);
BEGIN
  IF coalesce(current_setting('app.actor_kind', true), '') <> 'ai_job' THEN
    UPDATE public.catalog_products SET touched_by_person = true
     WHERE store_id = the_store AND id = the_product AND created_by_job IS NOT NULL AND NOT touched_by_person;
  END IF;
  RETURN NULL;
END
$$;

CREATE FUNCTION person_touch_collection() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  the_store uuid := coalesce(NEW.store_id, OLD.store_id);
  the_collection uuid := coalesce(NEW.collection_id, OLD.collection_id);
BEGIN
  IF coalesce(current_setting('app.actor_kind', true), '') <> 'ai_job' THEN
    UPDATE public.catalog_collections SET touched_by_person = true
     WHERE store_id = the_store AND id = the_collection AND created_by_job IS NOT NULL AND NOT touched_by_person;
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER person_touch AFTER INSERT OR UPDATE OR DELETE ON catalog_variants FOR EACH ROW EXECUTE FUNCTION person_touch_product();
CREATE TRIGGER person_touch AFTER INSERT OR UPDATE OR DELETE ON catalog_product_images FOR EACH ROW EXECUTE FUNCTION person_touch_product();
CREATE TRIGGER person_touch AFTER INSERT OR UPDATE OR DELETE ON catalog_product_options FOR EACH ROW EXECUTE FUNCTION person_touch_product();
CREATE TRIGGER person_touch AFTER INSERT OR UPDATE OR DELETE ON catalog_collection_products FOR EACH ROW EXECUTE FUNCTION person_touch_collection();

-- A person adding an entry to a type a job made: the type is theirs to keep (an entry has no job marker when a
-- person made it, so only an insert needs to be told).
CREATE FUNCTION person_touch_type() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('app.actor_kind', true), '') <> 'ai_job' THEN
    UPDATE public.content_types SET touched_by_person = true
     WHERE store_id = NEW.store_id AND id = NEW.type_id AND created_by_job IS NOT NULL AND NOT touched_by_person;
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER person_touch_type AFTER INSERT ON content_entries FOR EACH ROW EXECUTE FUNCTION person_touch_type();
