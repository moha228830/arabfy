-- m1 themes: the binary files of a version (spec 11.1): the images and fonts under assets/. theme_files holds
-- text only, so a hero image the AI made in the workshop had nowhere to live and the storefront served a 404.
-- theme_binaries is its twin for bytes, with the same rules: written once while the version is a draft, never
-- changed, gone only with its version, isolated per store. Size and hash are checked against the content.
-- Runs as arabfy_migrator. Backward-compatible: a new table, nothing existing changes.
CREATE TABLE theme_binaries (
  store_id uuid NOT NULL REFERENCES stores (id),
  version_id uuid NOT NULL,
  path text NOT NULL,
  content bytea NOT NULL,
  size integer NOT NULL,
  sha256 text NOT NULL,
  PRIMARY KEY (store_id, version_id, path),
  FOREIGN KEY (store_id, version_id) REFERENCES theme_versions (store_id, id) ON DELETE CASCADE,
  -- Under assets/, one plain file name or a sub-folder path, with an extension the contract allows for a binary
  -- (THEME_FOLDERS.assets without .css and .js, which are text) and no dot segment.
  CONSTRAINT theme_binaries_path_check CHECK (
    char_length(path) <= 255
    AND path ~ '^assets/[A-Za-z0-9][A-Za-z0-9._-]*(/[A-Za-z0-9][A-Za-z0-9._-]*)*\.(png|jpg|jpeg|webp|avif|woff2)$'
    AND path !~ '\.\.'
  ),
  -- LIMITS.imageFileBytes: 2 MiB.
  CONSTRAINT theme_binaries_size_check CHECK (size = octet_length(content) AND size <= 2097152),
  CONSTRAINT theme_binaries_sha256_check CHECK (sha256 = encode(sha256(content), 'hex'))
);

CREATE FUNCTION theme_binaries_guard_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  version_status text;
BEGIN
  -- Share-lock the version so it cannot leave draft between this check and the insert.
  SELECT v.status INTO version_status
    FROM theme_versions v WHERE v.store_id = NEW.store_id AND v.id = NEW.version_id
    FOR SHARE;
  -- No row: the foreign key reports it.
  IF version_status IS NOT NULL AND version_status <> 'draft' THEN
    RAISE EXCEPTION 'theme_binaries.sealed: binaries can be added to a draft only, this version is %', version_status
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION theme_binaries_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'theme_binaries.immutable: a theme binary never changes'
    USING ERRCODE = 'restrict_violation';
END
$$;

-- A binary goes only with its version (the cascade of a deleted version, when the version row is already gone).
CREATE FUNCTION theme_binaries_guard_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM theme_versions v WHERE v.store_id = OLD.store_id AND v.id = OLD.version_id) THEN
    RAISE EXCEPTION 'theme_binaries.immutable: a theme binary is deleted with its version, not by itself'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END
$$;

CREATE TRIGGER guard_insert BEFORE INSERT ON theme_binaries
  FOR EACH ROW EXECUTE FUNCTION theme_binaries_guard_insert();
CREATE TRIGGER guard_update BEFORE UPDATE ON theme_binaries
  FOR EACH ROW EXECUTE FUNCTION theme_binaries_guard_update();
CREATE TRIGGER guard_delete BEFORE DELETE ON theme_binaries
  FOR EACH ROW EXECUTE FUNCTION theme_binaries_guard_delete();

ALTER TABLE theme_binaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE theme_binaries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON theme_binaries
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

REVOKE UPDATE, DELETE ON theme_binaries FROM arabfy_app;
