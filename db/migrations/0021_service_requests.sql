-- m6 compat: the page's «اطلب موقعك» requests, the files they carry, and the
-- record that makes «ابدأ مع سنونو» idempotent. Runs as arabfy_migrator,
-- backward-compatible: it adds three tables and touches no existing one.
--
-- All three are PLATFORM tables, on purpose: a request is made by a visitor or an
-- account before any store is in question, so none has a store_id column and none
-- has row level security (the identity tables are the same case, spec 7). What
-- keeps them private is the grants and the use cases:
--   * arabfy_app (the program) reads and writes them only through the compat
--     module, which shows an account its own requests and nobody else's;
--   * arabfy_platform (platform admins' read only transactions, the queue screen
--     of m7) reads the requests and the files' metadata; the bytes of a file are
--     not granted to it yet, the screen that needs them asks for the grant;
--   * the `source` of a request is a salted hash of who asked, never an address.

CREATE TABLE service_uploads (
  id uuid PRIMARY KEY,
  kind text NOT NULL,
  media_type text NOT NULL,
  byte_size integer NOT NULL,
  bytes bytea NOT NULL,
  account_id uuid REFERENCES accounts (id) ON DELETE SET NULL,
  source text NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT service_uploads_kind_check CHECK (kind IN ('logo', 'voice')),
  CONSTRAINT service_uploads_size_check CHECK (byte_size BETWEEN 1 AND 6291456 AND byte_size = octet_length(bytes))
);

CREATE TABLE service_requests (
  id uuid PRIMARY KEY,
  kind text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  account_id uuid REFERENCES accounts (id) ON DELETE SET NULL,
  source text NOT NULL,
  name text,
  phone text NOT NULL,
  need text NOT NULL,
  logo_id uuid REFERENCES service_uploads (id),
  voice_id uuid REFERENCES service_uploads (id),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT service_requests_kind_check CHECK (kind IN ('quote', 'support', 'publish-app', 'private-server', 'consultation', 'build')),
  CONSTRAINT service_requests_status_check CHECK (status IN ('pending', 'replied', 'closed')),
  CONSTRAINT service_requests_need_check CHECK (char_length(need) BETWEEN 8 AND 1200),
  CONSTRAINT service_requests_phone_check CHECK (phone ~ '^\+?[0-9]{7,15}$'),
  CONSTRAINT service_requests_logo_key UNIQUE (logo_id),
  CONSTRAINT service_requests_voice_key UNIQUE (voice_id)
);
CREATE INDEX service_requests_account_idx ON service_requests (account_id, created_at DESC);
CREATE INDEX service_requests_source_idx ON service_requests (source, created_at DESC);
CREATE INDEX service_requests_queue_idx ON service_requests (status, created_at DESC);

-- One start per account and operation id: the page keeps the id while a form is open,
-- so a lost answer asked again is the same store, not a second one.
CREATE TABLE starter_operations (
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  operation_id text NOT NULL,
  created_store_id uuid NOT NULL REFERENCES stores (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, operation_id),
  CONSTRAINT starter_operations_operation_check CHECK (operation_id ~ '^[A-Za-z0-9_-]{1,56}$')
);

REVOKE ALL ON service_uploads, service_requests, starter_operations FROM arabfy_app, arabfy_platform;
GRANT SELECT, INSERT ON service_uploads TO arabfy_app;
GRANT SELECT, INSERT ON service_requests TO arabfy_app;
GRANT SELECT, INSERT ON starter_operations TO arabfy_app;
GRANT SELECT ON service_requests TO arabfy_platform;
GRANT SELECT (id, kind, media_type, byte_size, account_id, created_at) ON service_uploads TO arabfy_platform;
