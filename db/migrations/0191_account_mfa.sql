-- m26 part B (spec 18.13): two-step sign-in of an account. Platform tables (an
-- account belongs to no store): no store_id and no row level security, so
-- isolation is by privilege, like accounts and admin_mfa. Only the application
-- role reads them.

-- The secret is stored sealed by the secrets kernel (SEC-16), never as text.
-- `confirmed_at` is null while the person has not yet typed a code made from it:
-- until then nothing is asked at sign-in. `last_step` is the newest 30-second
-- step a code was accepted for, so a code works once.
CREATE TABLE account_mfa (
  account_id uuid PRIMARY KEY REFERENCES accounts (id),
  secret_envelope text NOT NULL,
  secret_key_id text NOT NULL,
  confirmed_at timestamptz,
  last_step bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL
);
REVOKE ALL ON account_mfa FROM arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT, DELETE ON account_mfa TO arabfy_app;
GRANT UPDATE (secret_envelope, secret_key_id, confirmed_at, last_step, created_at) ON account_mfa TO arabfy_app;

-- One-time recovery codes, shown once; only a salted scrypt hash is kept.
CREATE TABLE account_mfa_recovery_codes (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id),
  code_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX account_mfa_recovery_codes_account_idx ON account_mfa_recovery_codes (account_id);
REVOKE ALL ON account_mfa_recovery_codes FROM arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT ON account_mfa_recovery_codes TO arabfy_app;
GRANT UPDATE (used_at, revoked_at) ON account_mfa_recovery_codes TO arabfy_app;
