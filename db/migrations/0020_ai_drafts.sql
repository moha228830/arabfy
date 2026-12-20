-- m6 studio data tools (spec 12.5, BLD-11, BLD-12, BLD-22). Runs as
-- arabfy_migrator. Backward-compatible by construction (spec 6): nullable
-- columns, partial indexes and triggers; nothing is renamed or removed, and no
-- table is added, so the row level security of the tables below is untouched.
--
-- What the AI makes is a draft, and it is marked as the AI's: `created_by_job`
-- holds the job that made the row (null for everything a person made). The
-- marker is set when the row is born and never changes, so the AI can neither
-- put it on a merchant's row nor take it off its own. A row born with a marker
-- is born a draft; the merchant publishes it later, by hand, like any draft.
--
-- build_jobs also learns `summary`: what the engine said it did, kept with the
-- job in the database so a later job can start from it (spec 12.2 rule 9).

ALTER TABLE build_jobs ADD COLUMN summary text;
ALTER TABLE build_jobs ADD CONSTRAINT build_jobs_summary_check CHECK (summary IS NULL OR char_length(summary) <= 4000);

ALTER TABLE catalog_products ADD COLUMN created_by_job uuid;
ALTER TABLE catalog_collections ADD COLUMN created_by_job uuid;
ALTER TABLE content_types ADD COLUMN created_by_job uuid;
ALTER TABLE content_entries ADD COLUMN created_by_job uuid;
ALTER TABLE content_pages ADD COLUMN created_by_job uuid;

-- A job that is ever deleted leaves its rows as they are: they read as a person's, which is the safe way round.
ALTER TABLE catalog_products ADD CONSTRAINT catalog_products_created_by_job_fkey
  FOREIGN KEY (store_id, created_by_job) REFERENCES build_jobs (store_id, id) ON DELETE SET NULL (created_by_job);
ALTER TABLE catalog_collections ADD CONSTRAINT catalog_collections_created_by_job_fkey
  FOREIGN KEY (store_id, created_by_job) REFERENCES build_jobs (store_id, id) ON DELETE SET NULL (created_by_job);
ALTER TABLE content_types ADD CONSTRAINT content_types_created_by_job_fkey
  FOREIGN KEY (store_id, created_by_job) REFERENCES build_jobs (store_id, id) ON DELETE SET NULL (created_by_job);
ALTER TABLE content_entries ADD CONSTRAINT content_entries_created_by_job_fkey
  FOREIGN KEY (store_id, created_by_job) REFERENCES build_jobs (store_id, id) ON DELETE SET NULL (created_by_job);
ALTER TABLE content_pages ADD CONSTRAINT content_pages_created_by_job_fkey
  FOREIGN KEY (store_id, created_by_job) REFERENCES build_jobs (store_id, id) ON DELETE SET NULL (created_by_job);

-- What a job made, found by the job: the data check and the review read these.
CREATE INDEX catalog_products_job_idx ON catalog_products (store_id, created_by_job) WHERE created_by_job IS NOT NULL;
CREATE INDEX catalog_collections_job_idx ON catalog_collections (store_id, created_by_job) WHERE created_by_job IS NOT NULL;
CREATE INDEX content_types_job_idx ON content_types (store_id, created_by_job) WHERE created_by_job IS NOT NULL;
CREATE INDEX content_entries_job_idx ON content_entries (store_id, created_by_job) WHERE created_by_job IS NOT NULL;
CREATE INDEX content_pages_job_idx ON content_pages (store_id, created_by_job) WHERE created_by_job IS NOT NULL;

-- The marker is written once, at birth. ON DELETE SET NULL above is a cascade
-- action, which this trigger lets through (it runs on the row's own update only
-- when the marker changes from a job to something other than null).
CREATE FUNCTION ai_marker_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.created_by_job IS DISTINCT FROM OLD.created_by_job AND NEW.created_by_job IS NOT NULL THEN
    RAISE EXCEPTION 'ai_marker.immutable: the job that made a row is written once, when the row is made'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;

-- A row the AI makes is a draft. Types have no status: only the marker rule applies to them.
CREATE FUNCTION ai_marker_guard_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.created_by_job IS NOT NULL AND to_jsonb(NEW) ->> 'status' IS DISTINCT FROM 'draft'
     AND to_jsonb(NEW) ? 'status' THEN
    RAISE EXCEPTION 'ai_marker.draft_only: what a job makes is a draft until the merchant publishes it'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER ai_marker_update BEFORE UPDATE ON catalog_products FOR EACH ROW EXECUTE FUNCTION ai_marker_guard_update();
CREATE TRIGGER ai_marker_update BEFORE UPDATE ON catalog_collections FOR EACH ROW EXECUTE FUNCTION ai_marker_guard_update();
CREATE TRIGGER ai_marker_update BEFORE UPDATE ON content_types FOR EACH ROW EXECUTE FUNCTION ai_marker_guard_update();
CREATE TRIGGER ai_marker_update BEFORE UPDATE ON content_entries FOR EACH ROW EXECUTE FUNCTION ai_marker_guard_update();
CREATE TRIGGER ai_marker_update BEFORE UPDATE ON content_pages FOR EACH ROW EXECUTE FUNCTION ai_marker_guard_update();

CREATE TRIGGER ai_marker_insert BEFORE INSERT ON catalog_products FOR EACH ROW EXECUTE FUNCTION ai_marker_guard_insert();
CREATE TRIGGER ai_marker_insert BEFORE INSERT ON catalog_collections FOR EACH ROW EXECUTE FUNCTION ai_marker_guard_insert();
CREATE TRIGGER ai_marker_insert BEFORE INSERT ON content_entries FOR EACH ROW EXECUTE FUNCTION ai_marker_guard_insert();
CREATE TRIGGER ai_marker_insert BEFORE INSERT ON content_pages FOR EACH ROW EXECUTE FUNCTION ai_marker_guard_insert();

-- The summary is the one column of a job the runner writes after the job's creation
-- besides the ones 0005 lists; the application role may set it, nothing more.
GRANT UPDATE (summary) ON build_jobs TO arabfy_app;
