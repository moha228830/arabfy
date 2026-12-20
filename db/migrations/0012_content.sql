-- m4 content: typed field definitions, the limits of spec 9.4, the function that tells
-- a content type which theme versions use it (CNT-2), and the store forms of
-- spec 9.5 (CNT-4). Runs as arabfy_migrator. Backward-compatible by construction
-- (spec section 6): it adds a constraint to the empty-by-default field_defs, new
-- triggers, one function and two tables, and renames nothing.

-- ---------------------------------------------------------------------------
-- Field definitions (spec 9.4). content_types.field_defs is the schema of a
-- type: the admin form, the validation of every entry and the storefront
-- reader all work from it. Each element:
--   { "key": "city", "type": "text", "labelAr": "..", "labelEn": "..",
--     "required": false, "hidden": false [, "itemType": "text"] }
-- `itemType` is present exactly when `type` is "list", and is never "list"
-- itself. At most 40 fields, keys unique. The application validates first and
-- says why; this is the floor under it, so no code path stores a malformed
-- schema.
-- ---------------------------------------------------------------------------
CREATE FUNCTION content_field_defs_valid(defs jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN defs IS NULL OR jsonb_typeof(defs) <> 'array' THEN false
    WHEN jsonb_array_length(defs) > 40 THEN false
    ELSE
      NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(defs) AS d
        WHERE jsonb_typeof(d) <> 'object'
           OR jsonb_typeof(d -> 'key') IS DISTINCT FROM 'string'
           OR (d ->> 'key') !~ '^[a-z][a-z0-9_]{0,39}$'
           OR jsonb_typeof(d -> 'type') IS DISTINCT FROM 'string'
           OR (d ->> 'type') NOT IN ('text', 'rich_text', 'number', 'money', 'boolean', 'date', 'image', 'url',
                                     'product_ref', 'collection_ref', 'entry_ref', 'list')
           OR jsonb_typeof(d -> 'required') IS DISTINCT FROM 'boolean'
           OR jsonb_typeof(d -> 'hidden') IS DISTINCT FROM 'boolean'
           OR jsonb_typeof(d -> 'labelAr') IS DISTINCT FROM 'string'
           OR jsonb_typeof(d -> 'labelEn') IS DISTINCT FROM 'string'
           OR ((d ->> 'type') = 'list') IS DISTINCT FROM (d ? 'itemType')
           OR (d ? 'itemType' AND ((d ->> 'itemType') IS NULL OR (d ->> 'itemType') NOT IN
                ('text', 'rich_text', 'number', 'money', 'boolean', 'date', 'image', 'url',
                 'product_ref', 'collection_ref', 'entry_ref')))
      )
      AND (SELECT count(DISTINCT d ->> 'key') FROM jsonb_array_elements(defs) AS d) = jsonb_array_length(defs)
  END
$$;

GRANT EXECUTE ON FUNCTION content_field_defs_valid(jsonb) TO arabfy_app;

ALTER TABLE content_types
  ADD CONSTRAINT content_types_field_defs_valid_check CHECK (content_field_defs_valid(field_defs));

-- ---------------------------------------------------------------------------
-- The limits of spec 9.4: 50 types per store, 2000 entries per type. Two
-- inserts in the same instant must not both pass the count, so the trigger
-- takes a transaction-scoped advisory lock keyed by what is being counted.
-- ---------------------------------------------------------------------------
CREATE FUNCTION content_types_guard_limit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('content_types:' || NEW.store_id::text, 0));
  IF (SELECT count(*) FROM content_types WHERE store_id = NEW.store_id) >= 50 THEN
    RAISE EXCEPTION 'content_types.limit: a store has at most 50 content types'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION content_entries_guard_limit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('content_entries:' || NEW.store_id::text || NEW.type_id::text, 0));
  IF (SELECT count(*) FROM content_entries WHERE store_id = NEW.store_id AND type_id = NEW.type_id) >= 2000 THEN
    RAISE EXCEPTION 'content_entries.limit: a content type has at most 2000 entries'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER guard_limit BEFORE INSERT ON content_types
  FOR EACH ROW EXECUTE FUNCTION content_types_guard_limit();
CREATE TRIGGER guard_limit BEFORE INSERT ON content_entries
  FOR EACH ROW EXECUTE FUNCTION content_entries_guard_limit();

-- ---------------------------------------------------------------------------
-- Which theme versions use a field (CNT-2, spec 9.4 and 11.4). The content
-- module asks this function, not the theme tables: the Liquid files of the
-- published version and of every superseded one (the versions a rollback can
-- return to; retention has already deleted the rest). It runs as the caller, so
-- row level security still limits it to the store of the transaction. It is a
-- function and not a view so that the render role, which may read every view
-- (THM-22), has no door to theme files through it.
-- ---------------------------------------------------------------------------
CREATE FUNCTION content_theme_sources()
RETURNS TABLE (version_id uuid, version_status text, version_created_at timestamptz, path text, content text)
LANGUAGE sql
STABLE
AS $$
  SELECT v.id, v.status, v.created_at, f.path, f.content
  FROM theme_versions v
  JOIN theme_files f ON f.store_id = v.store_id AND f.version_id = v.id
  WHERE v.status IN ('published', 'superseded')
    AND f.path LIKE '%.liquid'
$$;

GRANT EXECUTE ON FUNCTION content_theme_sources() TO arabfy_app;

-- ---------------------------------------------------------------------------
-- form_submissions (spec 9.5): every contact message and newsletter sign-up is
-- a row the merchant sees in the panel. The visitor's address is kept only as a
-- SHA-256, enough to count and to block, never to identify. Kept 12 months.
-- mail_status says what happened to the notification to the store's own
-- address: the message is saved first, so a mail failure loses nothing.
-- ---------------------------------------------------------------------------
CREATE TABLE form_submissions (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  kind text NOT NULL,
  name text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  message text NOT NULL DEFAULT '',
  ip_hash text NOT NULL,
  mail_status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id),
  CONSTRAINT form_submissions_kind_check CHECK (kind IN ('contact', 'newsletter')),
  CONSTRAINT form_submissions_name_check CHECK (char_length(name) <= 100),
  CONSTRAINT form_submissions_email_check CHECK (char_length(email) <= 254),
  CONSTRAINT form_submissions_phone_check CHECK (char_length(phone) <= 40),
  CONSTRAINT form_submissions_message_check CHECK (char_length(message) <= 5000),
  CONSTRAINT form_submissions_ip_check CHECK (ip_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT form_submissions_mail_check CHECK (mail_status IN ('pending', 'sent', 'no_recipient', 'failed')),
  -- A contact message says something; a newsletter sign-up names an address.
  CONSTRAINT form_submissions_content_check CHECK (
    CASE kind WHEN 'contact' THEN btrim(message) <> '' ELSE btrim(email) <> '' END
  )
);
CREATE INDEX form_submissions_created_idx ON form_submissions (store_id, created_at DESC, id);

-- ---------------------------------------------------------------------------
-- form_rate_windows: the flood limit of spec 9.5, per visitor address and per
-- store, as fixed windows. One upsert counts a hit atomically, so two requests
-- in the same instant cannot both slip under the limit.
-- ---------------------------------------------------------------------------
CREATE TABLE form_rate_windows (
  store_id uuid NOT NULL REFERENCES stores (id),
  scope text NOT NULL,
  key text NOT NULL,
  window_start timestamptz NOT NULL,
  hits integer NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, scope, key, window_start),
  CONSTRAINT form_rate_windows_scope_check CHECK (scope IN ('ip', 'store')),
  CONSTRAINT form_rate_windows_hits_check CHECK (hits >= 0)
);
CREATE INDEX form_rate_windows_start_idx ON form_rate_windows (window_start);

-- ---------------------------------------------------------------------------
-- Row level security (spec section 7.1).
-- ---------------------------------------------------------------------------
ALTER TABLE form_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE form_submissions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON form_submissions
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE form_rate_windows ENABLE ROW LEVEL SECURITY;
ALTER TABLE form_rate_windows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON form_rate_windows
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
