-- m3 identity (spec section 8): accounts, sessions, recovery codes, e-mail
-- confirmation, the closed-beta allow-list, stream tickets and the attempt
-- counters behind the login limits. Runs as arabfy_migrator.
-- Backward-compatible by construction (spec section 6).
--
-- Every table here is a PLATFORM table: an account exists before any store
-- does, and a session belongs to a person, not to a store. So none has a
-- store_id and none has row level security, exactly like `stores`.
--
-- Because nothing here is isolated by a policy, isolation is by privilege:
--  - arabfy_platform reads no secret (only an account's non-secret columns);
--  - arabfy_render reads nothing (it has no default privileges);
--  - arabfy_app gets exactly the statements the identity use cases run, column
--    by column where a column must never change (see each table).
--
-- Secrets are never stored. A session token, a stream ticket, a recovery code
-- and an e-mail confirmation code are random values shown once; only their
-- SHA-256 hashes are kept (hex, 64 chars). A password is kept as an argon2id
-- PHC string.

-- The application cannot create or promote a platform admin: the first admin
-- is made by an operator on the server (spec section 8), so is_platform_admin
-- is a column arabfy_app can neither insert nor update.
CREATE TABLE accounts (
  id uuid PRIMARY KEY,
  -- Lower-cased and trimmed by the application; the checks make a stray
  -- spelling impossible to store, so the unique key is case-insensitive.
  email text NOT NULL,
  password_hash text NOT NULL,
  email_confirmed_at timestamptz,
  is_platform_admin boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  password_changed_at timestamptz,
  CONSTRAINT accounts_email_key UNIQUE (email),
  CONSTRAINT accounts_email_normal_check CHECK (email = lower(btrim(email)) AND email <> ''),
  CONSTRAINT accounts_password_hash_check CHECK (password_hash LIKE '$argon2id$%')
);

REVOKE ALL ON accounts FROM arabfy_app, arabfy_platform;
GRANT SELECT ON accounts TO arabfy_app;
-- The columns the use cases write: never is_platform_admin, never id or email afterwards.
GRANT INSERT (id, email, password_hash, created_at) ON accounts TO arabfy_app;
GRANT UPDATE (password_hash, email_confirmed_at, password_changed_at) ON accounts TO arabfy_app;
-- Enumerating work (notices, caps) may need who an account is, never how it signs in.
GRANT SELECT (id, email, email_confirmed_at, is_platform_admin, created_at) ON accounts TO arabfy_platform;

-- sessions: bearer tokens kept by the page. Idle expiry: expires_at is moved
-- forward each time the token is used. A row is never deleted by the app.
CREATE TABLE sessions (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id),
  token_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CONSTRAINT sessions_token_hash_key UNIQUE (token_hash),
  CONSTRAINT sessions_token_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$')
);

CREATE INDEX sessions_account_idx ON sessions (account_id) WHERE revoked_at IS NULL;

REVOKE ALL ON sessions FROM arabfy_app, arabfy_platform;
GRANT SELECT, INSERT ON sessions TO arabfy_app;
GRANT UPDATE (last_seen_at, expires_at, revoked_at) ON sessions TO arabfy_app;

-- recovery_codes: ten per account, shown once. used_at: spent by a recovery;
-- revoked_at: replaced by a newer sheet. Neither can be undone.
CREATE TABLE recovery_codes (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id),
  code_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  CONSTRAINT recovery_codes_hash_key UNIQUE (code_hash),
  CONSTRAINT recovery_codes_hash_check CHECK (code_hash ~ '^[0-9a-f]{64}$')
);

CREATE INDEX recovery_codes_account_idx ON recovery_codes (account_id);

REVOKE ALL ON recovery_codes FROM arabfy_app, arabfy_platform;
GRANT SELECT, INSERT ON recovery_codes TO arabfy_app;
GRANT UPDATE (used_at, revoked_at) ON recovery_codes TO arabfy_app;

-- email_confirmations: the 6-digit code sent to the account's own address. It
-- lives 30 minutes (the page says so) and dies after too many wrong tries.
-- consumed_at covers confirmed, replaced by a newer code, or never delivered.
CREATE TABLE email_confirmations (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id),
  code_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  CONSTRAINT email_confirmations_hash_check CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT email_confirmations_attempts_check CHECK (attempts >= 0),
  CONSTRAINT email_confirmations_expiry_check CHECK (expires_at > created_at)
);

CREATE INDEX email_confirmations_account_idx ON email_confirmations (account_id, created_at);

REVOKE ALL ON email_confirmations FROM arabfy_app, arabfy_platform;
GRANT SELECT, INSERT ON email_confirmations TO arabfy_app;
GRANT UPDATE (attempts, consumed_at) ON email_confirmations TO arabfy_app;

-- signup_allowlist: who may register while signup_mode is 'list' (spec section 8).
CREATE TABLE signup_allowlist (
  email text PRIMARY KEY,
  added_by uuid NOT NULL REFERENCES accounts (id),
  created_at timestamptz NOT NULL,
  CONSTRAINT signup_allowlist_email_check CHECK (email = lower(btrim(email)) AND email <> '')
);

REVOKE ALL ON signup_allowlist FROM arabfy_app, arabfy_platform;
GRANT SELECT, INSERT, DELETE ON signup_allowlist TO arabfy_app;

-- identity_settings: key/value platform settings of this module. The only key
-- today is signup_mode: 'list' (closed beta, the default until payment is
-- decided, spec 22.4) or 'open'. The row is seeded here; the app can change
-- its value and nothing else.
CREATE TABLE identity_settings (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT identity_settings_key_check CHECK (key IN ('signup_mode')),
  CONSTRAINT identity_settings_signup_mode_check CHECK (key <> 'signup_mode' OR value IN ('list', 'open'))
);

INSERT INTO identity_settings (key, value) VALUES ('signup_mode', 'list');

REVOKE ALL ON identity_settings FROM arabfy_app, arabfy_platform;
GRANT SELECT ON identity_settings TO arabfy_app;
GRANT UPDATE (value, updated_at) ON identity_settings TO arabfy_app;

-- stream_tickets: a one-shot, 60-second stand-in for the session token in a
-- live-stream link (spec section 8). It points at the session by id, never by
-- token, so a leaked link carries no credential that outlives it.
CREATE TABLE stream_tickets (
  id uuid PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES sessions (id),
  ticket_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  CONSTRAINT stream_tickets_hash_key UNIQUE (ticket_hash),
  CONSTRAINT stream_tickets_hash_check CHECK (ticket_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT stream_tickets_expiry_check CHECK (expires_at > created_at)
);

REVOKE ALL ON stream_tickets FROM arabfy_app, arabfy_platform;
GRANT SELECT, INSERT ON stream_tickets TO arabfy_app;
GRANT UPDATE (used_at) ON stream_tickets TO arabfy_app;

-- auth_attempts: failed-credential counters (IDN-4). One row per key; the two
-- kinds are the caller's address and the account (a hash of the normalised
-- e-mail, so an address nobody registered is limited too and the table holds
-- no e-mail). Logins, registrations and recoveries share the budget.
CREATE TABLE auth_attempts (
  kind text NOT NULL,
  subject text NOT NULL,
  failures integer NOT NULL DEFAULT 0,
  window_started_at timestamptz NOT NULL,
  blocked_until timestamptz,
  PRIMARY KEY (kind, subject),
  CONSTRAINT auth_attempts_kind_check CHECK (kind IN ('ip', 'account')),
  CONSTRAINT auth_attempts_failures_check CHECK (failures >= 0)
);

REVOKE ALL ON auth_attempts FROM arabfy_app, arabfy_platform;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth_attempts TO arabfy_app;
