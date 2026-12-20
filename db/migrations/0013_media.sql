-- m4 media: the pictures and fonts a store keeps (spec 4.1 file store, 17 upload
-- rules). Runs as arabfy_migrator. Backward-compatible by construction (spec 6).
--
-- One row per distinct file of a store: the same bytes uploaded twice are one
-- row ((store_id, sha256) is unique), so an upload is idempotent. The bytes
-- themselves live in the blob store, never here; storage_key says where, and
-- starts with the store id so no store can name another store's file.
--
-- The kind and the type are checked here as well as in the code: the database
-- refuses a type the upload rules never let in (no SVG, ever), a picture
-- without a size and a font with one. A row never changes once written (a
-- change of bytes is a new row); only delete is allowed besides insert.
--
-- Time: created_at is given by the application's injected clock, never by now().

CREATE TABLE media_objects (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  kind text NOT NULL,
  content_type text NOT NULL,
  byte_size integer NOT NULL,
  width integer,
  height integer,
  sha256 text NOT NULL,
  storage_key text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id),
  CONSTRAINT media_objects_store_sha_key UNIQUE (store_id, sha256),
  CONSTRAINT media_objects_kind_check CHECK (kind IN ('image', 'font')),
  CONSTRAINT media_objects_type_check CHECK (
    content_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'font/woff2')
  ),
  CONSTRAINT media_objects_kind_type_check CHECK ((kind = 'font') = (content_type = 'font/woff2')),
  CONSTRAINT media_objects_size_check CHECK (byte_size > 0 AND byte_size <= 2097152),
  CONSTRAINT media_objects_sha_check CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT media_objects_key_check CHECK (storage_key = store_id::text || '/' || sha256),
  -- A picture has a size; a font has none.
  CONSTRAINT media_objects_dimensions_check CHECK (
    CASE kind
      WHEN 'image' THEN width IS NOT NULL AND height IS NOT NULL AND width > 0 AND height > 0 AND width <= 4096 AND height <= 4096
      ELSE width IS NULL AND height IS NULL
    END
  )
);

-- The panel lists newest first: ids are UUIDv7, so the key order is the time order.
CREATE INDEX media_objects_store_idx ON media_objects (store_id, id DESC);

ALTER TABLE media_objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE media_objects FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_select ON media_objects FOR SELECT
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_insert ON media_objects FOR INSERT
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_delete ON media_objects FOR DELETE
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY platform_read ON media_objects FOR SELECT TO arabfy_platform
  USING (true);

-- A row is never updated: new bytes are a new row.
REVOKE UPDATE, TRUNCATE ON media_objects FROM arabfy_app;
REVOKE UPDATE, DELETE, TRUNCATE ON media_objects FROM arabfy_platform;
