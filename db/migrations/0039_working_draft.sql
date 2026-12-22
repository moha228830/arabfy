-- m15 working draft (spec 11.4.1): every way to change a theme meets on ONE working draft per store.
-- Runs as arabfy_migrator. Backward-compatible: new nullable or defaulted columns, nothing existing changes.
--
--  * theme_state.working_version_id: the head of the store's working draft, a `passed` version of the same store,
--    or NULL when nothing is waiting to be published. Cleared in the transaction that publishes it.
--  * theme_versions.source / actor_kind / actor_id / summary: who made a version, how, and a short line about it.
--    Written once with the version (the update guard below keeps them fixed).
--  * build_jobs.ui_locale: the page language the merchant asked in, so the chat answers in it instead of guessing
--    from the request text. NULL on jobs made before this column.

-- ---------------------------------------------------------------------------
-- Provenance of a version.
-- ---------------------------------------------------------------------------
ALTER TABLE theme_versions
  ADD COLUMN source text NOT NULL DEFAULT 'editor',
  ADD COLUMN actor_kind text NOT NULL DEFAULT 'system',
  ADD COLUMN actor_id text,
  ADD COLUMN summary text,
  ADD CONSTRAINT theme_versions_source_check CHECK (source IN ('ai', 'editor', 'code', 'starter', 'restore')),
  ADD CONSTRAINT theme_versions_actor_kind_check CHECK (actor_kind IN ('owner', 'staff', 'ai_job', 'platform_admin', 'app', 'system')),
  ADD CONSTRAINT theme_versions_actor_id_check CHECK (actor_id IS NULL OR char_length(actor_id) BETWEEN 1 AND 100),
  ADD CONSTRAINT theme_versions_summary_check CHECK (summary IS NULL OR char_length(summary) <= 300);

-- The same guard as 0004, plus the four new columns: a version never changes except its status and result.
CREATE OR REPLACE FUNCTION theme_versions_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.store_id <> OLD.store_id
     OR NEW.id <> OLD.id
     OR NEW.contract_version <> OLD.contract_version
     OR NEW.created_at <> OLD.created_at
     OR NEW.source <> OLD.source
     OR NEW.actor_kind <> OLD.actor_kind
     OR NEW.actor_id IS DISTINCT FROM OLD.actor_id
     OR NEW.summary IS DISTINCT FROM OLD.summary
     OR (NEW.parent_id IS DISTINCT FROM OLD.parent_id AND NEW.parent_id IS NOT NULL) THEN
    RAISE EXCEPTION 'theme_versions.immutable: a theme version never changes, only its status does'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW.status = OLD.status THEN
    IF NEW.gate_result IS DISTINCT FROM OLD.gate_result THEN
      RAISE EXCEPTION 'theme_versions.gate_result_locked: the gate result changes only together with the status'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NOT (
    (OLD.status = 'draft' AND NEW.status IN ('passed', 'failed'))
    OR (OLD.status = 'passed' AND NEW.status = 'published')
    OR (OLD.status = 'published' AND NEW.status = 'superseded')
    OR (OLD.status = 'superseded' AND NEW.status = 'published')
  ) THEN
    RAISE EXCEPTION 'theme_versions.transition: % -> % is not allowed', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------------------
-- The working draft pointer. The foreign key is composite, so it can only name a version of the SAME store; when
-- retention deletes that version the pointer is cleared (only that column), never the row.
-- ---------------------------------------------------------------------------
ALTER TABLE theme_state
  ADD COLUMN working_version_id uuid,
  ADD CONSTRAINT theme_state_working_fkey FOREIGN KEY (store_id, working_version_id)
    REFERENCES theme_versions (store_id, id) ON DELETE SET NULL (working_version_id);

-- Only a version that passed the gate can be the working draft: a draft or failed version is never what the
-- merchant sees, edits or publishes.
CREATE FUNCTION theme_state_guard_working() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  version_status text;
BEGIN
  IF NEW.working_version_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.working_version_id IS NOT DISTINCT FROM OLD.working_version_id THEN
    RETURN NEW;
  END IF;
  SELECT v.status INTO version_status FROM theme_versions v WHERE v.store_id = NEW.store_id AND v.id = NEW.working_version_id;
  IF version_status IS DISTINCT FROM 'passed' THEN
    RAISE EXCEPTION 'theme_state.working_not_passed: only a passed version can be the working draft, this one is %', coalesce(version_status, 'missing')
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER guard_working BEFORE INSERT OR UPDATE ON theme_state
  FOR EACH ROW EXECUTE FUNCTION theme_state_guard_working();

-- ---------------------------------------------------------------------------
-- The page language of a build job.
-- ---------------------------------------------------------------------------
ALTER TABLE build_jobs
  ADD COLUMN ui_locale text,
  ADD CONSTRAINT build_jobs_ui_locale_check CHECK (ui_locale IS NULL OR ui_locale IN ('ar', 'en'));

-- ---------------------------------------------------------------------------
-- Stores that exist: what used to be "the newest passed version" (a result waiting to be published) becomes their
-- working draft, so nothing the merchant has not published yet disappears; versions a build job made are `ai`.
-- A store at a time, because the tables' row level security names the store the transaction is for.
-- ---------------------------------------------------------------------------
-- The version guard above refuses to change `source`, which is right for every writer but this one-time fill of what the
-- column could not know before it existed: the guard is off for the length of the backfill, in this transaction.
ALTER TABLE theme_versions DISABLE TRIGGER guard_update;

DO $$
DECLARE
  made record;
  waiting uuid;
BEGIN
  -- The stores come from `stores`, which row level security does not cover: theme_versions shows this role no row until
  -- a store is named, so listing the stores from it found none and the backfill silently did nothing.
  FOR made IN SELECT s.id AS store_id FROM public.stores s LOOP
    PERFORM set_config('app.store_id', made.store_id::text, true);
    UPDATE public.theme_versions v SET source = 'ai', actor_kind = 'ai_job'
      WHERE v.store_id = made.store_id AND EXISTS (
        SELECT 1 FROM public.build_jobs j WHERE j.store_id = v.store_id AND j.result_theme_version_id = v.id);
    SELECT v.id INTO waiting FROM public.theme_versions v
      WHERE v.store_id = made.store_id AND v.status = 'passed'
        AND NOT EXISTS (SELECT 1 FROM public.theme_versions p WHERE p.store_id = v.store_id AND p.status IN ('published', 'superseded') AND p.created_at > v.created_at)
      ORDER BY v.created_at DESC, v.id DESC LIMIT 1;
    IF waiting IS NOT NULL THEN
      INSERT INTO public.theme_state (store_id, working_version_id) VALUES (made.store_id, waiting)
        ON CONFLICT (store_id) DO UPDATE SET working_version_id = EXCLUDED.working_version_id;
    END IF;
    waiting := NULL;
  END LOOP;
  PERFORM set_config('app.store_id', '', true);
END
$$;

ALTER TABLE theme_versions ENABLE TRIGGER guard_update;
