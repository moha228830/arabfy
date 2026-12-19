-- m1 themes: versions, their files, the lock row for publishing, and preview
-- tokens (spec sections 11.4, 11.5). Runs as arabfy_migrator. Backward-compatible
-- by construction (spec section 6).
--
-- The rules of spec 11.4 and 11.5 live HERE, in the database, so no code path
-- can get around them (THM-3): only a version that passed the gate can be
-- published, versions and their files never change, statuses move along the
-- table of 11.4 only, and a store has at most one published version.

-- ---------------------------------------------------------------------------
-- What "the gate passed" means for a recorded gate result: the result says so,
-- every one of the eleven checks is present, and none failed (it mirrors
-- gatePassed() in src/modules/themes/domain/gate-types.ts). A bare
-- {"passed": true} is not enough.
-- ---------------------------------------------------------------------------
CREATE FUNCTION theme_gate_passed(result jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN result IS NULL OR jsonb_typeof(result) <> 'object' THEN false
    WHEN result -> 'passed' IS DISTINCT FROM 'true'::jsonb THEN false
    WHEN jsonb_typeof(result -> 'checks') IS DISTINCT FROM 'array' THEN false
    ELSE
      NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(result -> 'checks') AS c
        WHERE c ->> 'outcome' IS NULL OR c ->> 'outcome' NOT IN ('pass', 'warn', 'skipped')
      )
      AND (
        SELECT count(DISTINCT c ->> 'id') FROM jsonb_array_elements(result -> 'checks') AS c
        WHERE c ->> 'id' IN ('b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8', 'b9', 'b10', 'b11')
      ) = 11
  END
$$;

GRANT EXECUTE ON FUNCTION theme_gate_passed(jsonb) TO arabfy_app;

-- ---------------------------------------------------------------------------
-- theme_versions: every save is a new version that never changes; only its
-- status and the gate result that goes with a status can.
-- ---------------------------------------------------------------------------
CREATE TABLE theme_versions (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  -- The version this one was built from. Retention may delete the parent; the
  -- link is then cleared (the only change a version column ever undergoes).
  parent_id uuid,
  status text NOT NULL DEFAULT 'draft',
  contract_version integer NOT NULL,
  gate_result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, parent_id) REFERENCES theme_versions (store_id, id) ON DELETE SET NULL (parent_id),
  CONSTRAINT theme_versions_status_check CHECK (status IN ('draft', 'passed', 'failed', 'published', 'superseded')),
  CONSTRAINT theme_versions_contract_check CHECK (contract_version >= 1),
  CONSTRAINT theme_versions_parent_check CHECK (parent_id IS NULL OR parent_id <> id),
  -- THM-3: a draft has no result; failed has one that did not pass; passed,
  -- published and superseded all have one that passed.
  CONSTRAINT theme_versions_gate_check CHECK (
    CASE status
      WHEN 'draft' THEN gate_result IS NULL
      WHEN 'failed' THEN coalesce(jsonb_typeof(gate_result) = 'object', false) AND NOT theme_gate_passed(gate_result)
      ELSE theme_gate_passed(gate_result)
    END
  )
);

-- A store has at most one published version (spec 11.4).
CREATE UNIQUE INDEX theme_versions_one_published_idx ON theme_versions (store_id) WHERE status = 'published';
CREATE INDEX theme_versions_store_created_idx ON theme_versions (store_id, created_at);

CREATE FUNCTION theme_versions_guard_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'draft' THEN
    RAISE EXCEPTION 'theme_versions.born_draft: a version is created as a draft, not as %', NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION theme_versions_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Immutable after insert: everything except status and gate_result. The one
  -- exception is the parent link being cleared when retention deleted the parent.
  IF NEW.store_id <> OLD.store_id
     OR NEW.id <> OLD.id
     OR NEW.contract_version <> OLD.contract_version
     OR NEW.created_at <> OLD.created_at
     OR (NEW.parent_id IS DISTINCT FROM OLD.parent_id AND NEW.parent_id IS NOT NULL) THEN
    RAISE EXCEPTION 'theme_versions.immutable: a theme version never changes, only its status does'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW.status = OLD.status THEN
    -- The gate result belongs to a status change; on its own it cannot be rewritten.
    IF NEW.gate_result IS DISTINCT FROM OLD.gate_result THEN
      RAISE EXCEPTION 'theme_versions.gate_result_locked: the gate result changes only together with the status'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- Spec 11.4: draft -> passed | failed, passed -> published, published ->
  -- superseded, superseded -> published (rollback). Nothing else.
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

CREATE FUNCTION theme_versions_guard_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'published' THEN
    RAISE EXCEPTION 'theme_versions.published_delete: the published version cannot be deleted'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END
$$;

CREATE TRIGGER guard_insert BEFORE INSERT ON theme_versions
  FOR EACH ROW EXECUTE FUNCTION theme_versions_guard_insert();
CREATE TRIGGER guard_update BEFORE UPDATE ON theme_versions
  FOR EACH ROW EXECUTE FUNCTION theme_versions_guard_update();
CREATE TRIGGER guard_delete BEFORE DELETE ON theme_versions
  FOR EACH ROW EXECUTE FUNCTION theme_versions_guard_delete();

-- ---------------------------------------------------------------------------
-- theme_files: text files of a version (binaries such as images are not kept
-- here). Size and hash are checked against the content, never trusted.
-- ---------------------------------------------------------------------------
CREATE TABLE theme_files (
  store_id uuid NOT NULL REFERENCES stores (id),
  version_id uuid NOT NULL,
  path text NOT NULL,
  content text NOT NULL,
  size integer NOT NULL,
  sha256 text NOT NULL,
  PRIMARY KEY (store_id, version_id, path),
  FOREIGN KEY (store_id, version_id) REFERENCES theme_versions (store_id, id) ON DELETE CASCADE,
  CONSTRAINT theme_files_path_check CHECK (path <> '' AND char_length(path) <= 255),
  CONSTRAINT theme_files_size_check CHECK (size = octet_length(content)),
  CONSTRAINT theme_files_sha256_check CHECK (sha256 = encode(sha256(convert_to(content, 'UTF8')), 'hex'))
);

CREATE FUNCTION theme_files_guard_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  version_status text;
BEGIN
  -- Share-lock the version so it cannot leave draft between this check and the insert.
  SELECT v.status INTO version_status
    FROM theme_versions v WHERE v.store_id = NEW.store_id AND v.id = NEW.version_id
    FOR SHARE;
  -- No row: the foreign key reports it.
  IF version_status IS NOT NULL AND version_status <> 'draft' THEN
    RAISE EXCEPTION 'theme_files.sealed: files can be added to a draft only, this version is %', version_status
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION theme_files_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'theme_files.immutable: a theme file never changes'
    USING ERRCODE = 'restrict_violation';
END
$$;

-- A file goes only with its version (the cascade of a deleted version, when the
-- version row is already gone); never by itself.
CREATE FUNCTION theme_files_guard_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM theme_versions v WHERE v.store_id = OLD.store_id AND v.id = OLD.version_id) THEN
    RAISE EXCEPTION 'theme_files.immutable: a theme file is deleted with its version, not by itself'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END
$$;

CREATE TRIGGER guard_insert BEFORE INSERT ON theme_files
  FOR EACH ROW EXECUTE FUNCTION theme_files_guard_insert();
CREATE TRIGGER guard_update BEFORE UPDATE ON theme_files
  FOR EACH ROW EXECUTE FUNCTION theme_files_guard_update();
CREATE TRIGGER guard_delete BEFORE DELETE ON theme_files
  FOR EACH ROW EXECUTE FUNCTION theme_files_guard_delete();

-- ---------------------------------------------------------------------------
-- theme_state: one row per store, the thing publishing takes a row lock on
-- (spec 11.4: one transaction under a lock on the store's row).
-- ---------------------------------------------------------------------------
CREATE TABLE theme_state (
  store_id uuid NOT NULL REFERENCES stores (id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id)
);

-- ---------------------------------------------------------------------------
-- preview_tokens: a preview address carries a random token (spec 4.2, 11.4).
-- Only its SHA-256 is stored; the token itself exists in the merchant's URL.
-- ---------------------------------------------------------------------------
CREATE TABLE preview_tokens (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  token_hash text NOT NULL,
  theme_version_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, theme_version_id) REFERENCES theme_versions (store_id, id) ON DELETE CASCADE,
  CONSTRAINT preview_tokens_hash_key UNIQUE (store_id, token_hash),
  CONSTRAINT preview_tokens_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT preview_tokens_expiry_check CHECK (expires_at > created_at)
);
CREATE INDEX preview_tokens_expires_idx ON preview_tokens (expires_at);

-- ---------------------------------------------------------------------------
-- Row level security (spec section 7.1) and privileges.
-- ---------------------------------------------------------------------------
ALTER TABLE theme_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE theme_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON theme_versions
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE theme_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE theme_files FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON theme_files
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE theme_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE theme_state FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON theme_state
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE preview_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE preview_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON preview_tokens
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

-- The application role may change a version's status and gate result and
-- nothing else; files and tokens are written once. Files leave only with their
-- version (the cascade runs with the table owner's rights).
REVOKE UPDATE ON theme_versions FROM arabfy_app;
GRANT UPDATE (status, gate_result) ON theme_versions TO arabfy_app;
REVOKE UPDATE, DELETE ON theme_files FROM arabfy_app;
REVOKE UPDATE ON preview_tokens FROM arabfy_app;
